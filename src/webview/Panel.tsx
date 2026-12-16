import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { languages } from "../shared/languages";
import { indexDefinitions } from "../shared/definitions";
import { classRelations } from "../shared/classes";
import { ClassView } from "./ClassView";
import { CallMap } from "./CallMap";
import { decoratorFlows } from "../shared/decorators";
import { DecoratorView } from "./DecoratorView";
import type { LineLocation } from "../shared/messages";
import type { Structure } from "../shared/structure";
import type { RecordingMessage } from "../shared/recording";
import { RecordingButton, RecordingNotice, RecordingView } from "./RecordingView";
import { StructureView, type SelectNode } from "./StructureView";
import { usePlayback, type RequestStep } from "./usePlayback";

interface PanelProps {
  location: LineLocation | null;
  structure: Structure | null;
  onSelect: SelectNode;
  recording: RecordingMessage | null;
  requestStep: RequestStep;
  onControl(): void;
}

const tabs = ["구조", "실행 기록"];

function recordStatus(recording: RecordingMessage | null) {
  const record = recording?.record;
  if (recording?.active) return "기록 중";
  if (!record) return "기록 없음";
  if (record.stale) return "오래된 기록";
  return record.outcome.status === "complete" ? "기록 완료" : "여기까지 관측";
}

export function Panel({
  location,
  structure,
  onSelect,
  recording,
  onControl,
  requestStep,
}: PanelProps) {
  const language = location && languages[location.languageId];
  const structureOnly = language?.recording === false;
  const runControl = !structureOnly || recording?.active ? recording : null;
  const [active, setActive] = useState(0);
  const nodes = structure?.status === "ready" ? structure.nodes : undefined;
  const definitions = useMemo(() => nodes && indexDefinitions(nodes), [nodes]);
  const playback = usePlayback(
    structureOnly ? null : recording,
    active === 1,
    location?.nodeId,
    requestStep,
    definitions,
  );
  const decorators = useMemo(
    () => (definitions ? decoratorFlows(definitions, playback.timeline) : []),
    [definitions, playback.timeline],
  );
  const relations = useMemo(
    () => definitions && classRelations(definitions, playback.timeline),
    [definitions, playback.timeline],
  );
  const controls = {
    playback,
    seek,
    status: structureOnly ? "코드에서 찾은 후보" : recordStatus(recording),
  };
  const links = {
    select: onSelect,
    activeId: structure?.status === "ready" ? structure.activeId : null,
    currentId: playback.step.frame?.call.definition?.nodeId,
  };
  const structurePane = useRef<HTMLElement>(null);
  const keyboardLink = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    function returnToLink() {
      const link = keyboardLink.current;
      keyboardLink.current = null;
      // 스크롤한 Webview로 돌아올 때 VS Code가 본문까지만 초점을 복원할 수 있다.
      if (document.activeElement === document.body && link?.ariaCurrent === "location") {
        link.focus();
      }
    }
    window.addEventListener("focus", returnToLink);
    return () => {
      keyboardLink.current = null;
      window.removeEventListener("focus", returnToLink);
    };
  }, [nodes]);
  useEffect(() => {
    if (!links.activeId || !structurePane.current) return;
    // 같은 위치가 여러 번 보이면 화면에 있는 항목을 유지하고, 모두 벗어나면 코드 구조로 간다.
    const selected = Array.from(
      structurePane.current.querySelectorAll('[aria-current="location"]'),
    );
    const visible = selected.find((item) => {
      const rect = item.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < window.innerHeight;
    });
    (visible ?? selected.at(-1))?.scrollIntoView({ block: "nearest" });
  }, [links.activeId]);
  const focusTimeline = useRef(false);
  useLayoutEffect(() => {
    if (active === 1 && focusTimeline.current) {
      focusTimeline.current = false;
      playback.sliderRef.current?.focus();
    }
  }, [active, playback.sliderRef]);

  function seek(seq: number) {
    if (!playback.timeline) return;
    playback.player.seek(seq);
    if (active === 1) playback.sliderRef.current?.focus();
    else {
      focusTimeline.current = true;
      setActive(1);
    }
  }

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

  if (!location && !recording?.record && !recording?.active) {
    return (
      <main>
        <h1>코드 파일을 열어 주세요</h1>
        <p>로컬 파일을 열고 언어 모드가 Python, JavaScript 또는 TypeScript인지 확인하세요.</p>
      </main>
    );
  }

  return (
    <main>
      <header className="file-header">
        <h1>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M14 2H5v20h14V7Zm0 0v5h5M10 11l-2.5 3 2.5 3m4-6 2.5 3-2.5 3" />
          </svg>
          <bdi>{location?.fileName ?? "코드 파일을 열어 주세요"}</bdi>
        </h1>
        {runControl && (
          <RecordingButton
            state={runControl}
            onClick={() => {
              if (!structureOnly) setActive(1);
              onControl();
            }}
          />
        )}
      </header>
      {runControl && <RecordingNotice state={runControl} />}
      {structureOnly ? (
        <div className="support" role="status">
          {language.name} · 구조만 지원
        </div>
      ) : (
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
      )}
      <section
        ref={structurePane}
        onClickCapture={(event) => {
          keyboardLink.current =
            event.detail === 0 && event.target instanceof HTMLButtonElement ? event.target : null;
        }}
        role={structureOnly ? "region" : "tabpanel"}
        id="view-0"
        aria-label={structureOnly ? "구조" : undefined}
        aria-labelledby={structureOnly ? undefined : "tab-0"}
        hidden={!structureOnly && active !== 0}
      >
        {location ? (
          <>
            <header className="location-bar">
              <h2>현재 위치</h2>
              <span role="status">
                {location.line + 1}행 · {location.character + 1}열
              </span>
              <button onClick={() => onSelect(location.nodeId)}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20 12H4m7-7-7 7 7 7" />
                </svg>
                편집기에서 {location.line + 1}행 선택
              </button>
            </header>
            <pre>{location.preview.trim() ? <code>{location.preview}</code> : <em>빈 줄</em>}</pre>
            {definitions && (
              <CallMap
                index={definitions}
                links={links}
                hasRelations={!!decorators.length || !!relations?.classes.length}
              />
            )}
            <DecoratorView flows={decorators} {...controls} links={links} />
            {relations && <ClassView relations={relations} links={links} {...controls} />}
            {structure && (
              <StructureView
                languageId={location.languageId}
                structure={structure}
                onSelect={onSelect}
                currentCall={
                  active === 0 && !playback.stale && !recording?.active
                    ? (playback.step.frame?.call ?? null)
                    : null
                }
              />
            )}
          </>
        ) : (
          <p>구조를 보려면 로컬 Python, JavaScript 또는 TypeScript 파일을 여세요.</p>
        )}
      </section>
      {!structureOnly && (
        <section
          role="tabpanel"
          id="view-1"
          aria-labelledby="tab-1"
          hidden={active !== 1}
          tabIndex={0}
        >
          <RecordingView state={recording} playback={playback}>
            <DecoratorView flows={decorators} {...controls} />
            {relations && <ClassView relations={relations} {...controls} />}
          </RecordingView>
        </section>
      )}
    </main>
  );
}
